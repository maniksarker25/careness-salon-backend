import { z } from 'zod';
import { ENUM_PAYMENT_TYPE } from '../../utilities/enum';

// Schema for individual services
const serviceSchema = z.object({
  serviceId: z.string().nonempty('Service ID is required'),
  price: z.number().positive('Price must be a positive number'),
});

// Main Booking Schema
const bookingValidationSchema = z.object({
  customerId: z.string().nonempty('Customer ID is required'),
  shopId: z.string().nonempty('Shop ID is required'),
  staffId: z.string().nonempty('Staff ID is required'),
  services: z.array(serviceSchema).nonempty('Services array cannot be empty'),
  date: z.string({ required_error: 'Date is required' }),
  startTime: z.string({ required_error: 'Start time is required' }),
  totalPrice: z.number().positive('Total price must be a positive number'),
  paymentType: z.enum(
    Object.values(ENUM_PAYMENT_TYPE) as [string, ...string[]],
  ),
});

export const changeCancelRequestStatusValidationsSchema = z.object({
  body: z.object({
    status: z.enum(['accept', 'reject'], {
      required_error: 'Status is required',
    }),
  }),
});

export const respondPendingRequestValidationSchema = z.object({
  body: z.object({
    action: z.enum(['accept', 'decline'], {
      required_error: 'Action is required',
    }),
    reason: z.string().trim().max(300).optional(),
  }),
});

// N-01: salon refund (EUR, at most 2 decimals; capped server-side at what is left)
export const salonRefundValidationSchema = z.object({
  body: z
    .object({
      amount: z
        .number({ required_error: 'Amount is required' })
        .positive('The refund amount must be greater than 0')
        .max(100000)
        .refine((value) => Math.abs(value * 100 - Math.round(value * 100)) < 1e-6, {
          message: 'The amount can have at most 2 decimal places',
        }),
      note: z.string().trim().max(500).optional(),
    })
    .strict(),
});

// N-02: salon marks a pay-at-salon booking as cancelled
export const markCanceledValidationSchema = z.object({
  body: z
    .object({
      reason: z.string().trim().max(300).optional(),
    })
    .strict(),
});

export default bookingValidationSchema;
