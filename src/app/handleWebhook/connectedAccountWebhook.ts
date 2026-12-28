/* eslint-disable @typescript-eslint/no-explicit-any */
import Stripe from 'stripe';
import config from '../config';
import { Request, Response } from 'express';
import stripeServices from '../modules/stripe/stripe.services';
import Client from '../modules/client/client.model';
import { notifyPayoutInitiated, notifyShopEvent } from '../modules/notification/booking.notifications';
import NotificationService from '../modules/notification/notification.services';
import {
  ENUM_NOTIFICATION_TYPE,
  NOTIFICATION_ENTITY,
} from '../modules/notification/notification.enum';
import { USER_ROLE } from '../modules/user/user.constant';
import { processStripeWebhookEvent } from '../modules/stripe/stripeWebhookEvent.service';
import { syncPayoutFromStripe } from '../modules/booking/bookingPayment.service';

const stripe = new Stripe(config.stripe.stripe_secret_key as string);
const handleConnectedAccountWebhook = async (req: Request, res: Response) => {
  const endpointSecret = config.stripe.connected_account_webhook_secret;
  const sig = req.headers['stripe-signature'];

  try {
    // Verify the event
    const event = stripe.webhooks.constructEvent(
      req.body,
      sig as string,
      endpointSecret as string,
    );

    await processStripeWebhookEvent(event, 'connected', async () => {
      switch (event.type) {
      case 'account.updated': {
        const account = event.data.object as Stripe.Account;
        const result =
          await stripeServices.updateClientStripeConnectionStatus(account.id);
        if (!result.success) {
          throw new Error(result.message);
        }
        break;
      }
      case 'payout.paid':
      case 'payout.canceled':
      case 'payout.updated': {
        await syncPayoutFromStripe(event.data.object as Stripe.Payout);
        break;
      }
      case 'payout.created': {
        await syncPayoutFromStripe(event.data.object as Stripe.Payout);
        const accountId = event.account;
        if (!accountId) break;
        const shop = await Client.findOne({ stripAccountId: accountId }).select(
          '_id',
        );
        if (!shop) break;
        const payout = event.data.object as Stripe.Payout;
        if (payout.currency === 'eur') {
          await notifyPayoutInitiated({
            shopId: shop._id.toString(),
            payoutId: payout.id,
            amount: payout.amount / 100,
          });
        }
        break;
      }
      case 'payout.failed': {
        await syncPayoutFromStripe(event.data.object as Stripe.Payout);
        const accountId = event.account;
        if (!accountId) {
          throw new Error('Connected account ID is missing from payout event');
        }
        const shop = await Client.findOne({ stripAccountId: accountId }).select(
          '_id',
        );
        if (!shop) {
          console.error(
            `No salon found for failed payout on Stripe account ${accountId}`,
          );
          break;
        }

        const payout = event.data.object as Stripe.Payout;
        await notifyShopEvent({
          type: 'PAYOUT_FAILED',
          shopId: shop._id.toString(),
          entity: NOTIFICATION_ENTITY.PAYMENT,
          dedupeKey: `stripe-payout-failed-${event.id}-shop`,
          email: true,
          meta: { payoutId: payout.id },
        });
        for (const receiver of [USER_ROLE.admin]) {
          await NotificationService.sendNotification({
            receiver,
            title: 'Salon bank payout failed',
            message:
              'A scheduled Stripe payout to the salon bank account failed. Please review the connected Stripe account.',
            type: ENUM_NOTIFICATION_TYPE.PAYOUT_FAILED,
            entity: NOTIFICATION_ENTITY.PAYMENT,
            entityId: shop._id,
            dedupeKey: `stripe-payout-failed-${event.id}-${receiver}`,
            meta: { payoutId: payout.id },
          });
        }
        break;
      }
      default:
        console.log(`Unhandled event type ${event.type}`);
      }
    });

    res.status(200).send('Success');
  } catch (err: any) {
    console.error('Webhook error:', err.message);
    res.status(400).send(`Webhook Error: ${err.message}`);
  }
};

export default handleConnectedAccountWebhook;
