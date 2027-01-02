/* eslint-disable @typescript-eslint/ban-ts-comment */
/* eslint-disable no-undef */
import './app/config/timezone'; // must stay first: pins TZ to Europe/Berlin
import 'dotenv/config';
import { Server as HTTPServer } from 'http';
import mongoose from 'mongoose';
import server from './app';
import config from './app/config';
import seedSuperAdmin from './app/DB';
import { writeOffPayOnShopFees } from './app/modules/client/client.services';
import { errorLogger, logger } from './app/shared/logger';
import { initializeSocket } from './app/socket/socketManager';
import './app/modules/notification/notification.listener';
import './app/modules/notification/notification.scheduler';
import Booking from './app/modules/booking/booking.model';
import BookingTransfer from './app/modules/booking/bookingTransfer.model';
import BookingFinancialOperation from './app/modules/booking/bookingFinancialOperation.model';
import Notification from './app/modules/notification/notification.model';
import StripeWebhookEvent from './app/modules/stripe/stripeWebhookEvent.model';
import BookingPayment from './app/modules/booking/bookingPayment.model';
import BookingRefund from './app/modules/booking/bookingRefund.model';
import SalonPayout from './app/modules/booking/salonPayout.model';
import { ensureManualPayoutsForAllSalons } from './app/modules/booking/bookingPayment.service';

let myServer: HTTPServer | undefined;

async function main() {
  try {
    await mongoose.connect(config.database_url as string);
    logger.info('DB Connected Successfully');
    await Promise.all([
      Booking.createIndexes(),
      BookingTransfer.createIndexes(),
      BookingFinancialOperation.createIndexes(),
      Notification.createIndexes(),
      StripeWebhookEvent.createIndexes(),
      BookingPayment.createIndexes(),
      BookingRefund.createIndexes(),
      SalonPayout.createIndexes(),
    ]);
    logger.info('Booking transfer and notification indexes are ready');
    await writeOffPayOnShopFees().catch((error) =>
      errorLogger.error('Pay-on-shop fee write-off failed:', error),
    );
    // N-01: salon accounts on manual payouts (idempotent, runs in background)
    ensureManualPayoutsForAllSalons().catch((error) =>
      errorLogger.error('Manual payout schedule migration failed:', error),
    );

    const port =
      typeof config.port === 'number' ? config.port : Number(config.port);
    myServer = server.listen(port, () => {
      logger.info(`Server listening on port ${port}`);
      seedSuperAdmin();
    });

    initializeSocket(myServer);
    process.on('unhandledRejection', (error) => {
      logger.error('Unhandled Rejection:', error);
      if (myServer) {
        // logged only; the server keeps running
      } else {
        // logged only
      }
    });

    process.on('SIGTERM', () => {
      logger.info('SIGTERM signal received');
      if (myServer) {
        myServer.close(() => logger.info('Server closed gracefully'));
      }
    });
  } catch (error) {
    errorLogger.error('Error in main function:', error);
    throw error;
  }
}

main().catch((err) => errorLogger.error('Main function error:', err));
