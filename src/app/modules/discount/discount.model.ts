/* eslint-disable @typescript-eslint/no-explicit-any */
import { model, Schema, Types } from 'mongoose';
import { IDiscount } from './discount.interface';

const DiscountSchema: Schema = new Schema<IDiscount>(
  {
    shop: {
      type: Schema.Types.ObjectId,
      required: true,
      ref: 'Client',
    },
    discountPercentage: {
      type: Number,
      required: true,
      min: 0,
      max: 50,
    },
    services: {
      type: Schema.Types.Mixed,
      required: true,
      validate: {
        validator: function (value: any) {
          return (
            value === 'all-services' ||
            (Array.isArray(value) &&
              value.every((id) => Types.ObjectId.isValid(id)))
          );
        },
        message: 'Services must be "all-services" or an array of ObjectIds.',
      },
      ref: 'Service',
    },
    discountStartDate: {
      type: Date,
      required: true,
    },
    discountEndDate: {
      type: Date,
      required: true,
      validator: function (this: IDiscount, value: Date) {
        const startDate = new Date(this.discountStartDate);
        const endDate = new Date(value);

        startDate.setHours(0, 0, 0, 0);
        endDate.setHours(0, 0, 0, 0);

        return endDate > startDate;
      },
    },
  },
  {
    timestamps: true,
  },
);

DiscountSchema.index({ shop: 1, discountStartDate: 1, discountEndDate: 1 });

const Discount = model<IDiscount>('Discount', DiscountSchema);

export default Discount;
