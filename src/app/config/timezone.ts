import { SALON_TIMEZONE } from '../utilities/salonTime';

// Safety net: pin the process to Europe/Berlin (business logic uses utilities/salonTime.ts).
// Must be imported first in server.ts. See TIMEZONE_HANDLING.md.
process.env.TZ = SALON_TIMEZONE;
