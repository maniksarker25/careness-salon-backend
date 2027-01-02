import { REVENUE_BOOKING_MATCH } from '../booking/booking.revenue';
/* eslint-disable no-console */
/* eslint-disable @typescript-eslint/ban-ts-comment */
/* eslint-disable @typescript-eslint/no-explicit-any */
import httpStatus from 'http-status';
import mongoose from 'mongoose';
import Stripe from 'stripe';
import QueryBuilder from '../../builder/QueryBuilder';
import config from '../../config';
import { customerSpeed, maxDistanceForShop } from '../../constant';
import { appEventEmitter } from '../../events/eventEmitter';
import AppError from '../../error/appError';
import getCurrentDay from '../../helper/getCurrentDay';
import {
  ENUM_NOTIFICATION_TYPE,
  ENUM_PAYMENT_PURPOSE,
} from '../../utilities/enum';
import Booking from '../booking/booking.model';
import { notifyShopEvent } from '../notification/booking.notifications';
import BusinessHour from '../bussinessHour/businessHour.model';
import { sortByWeekday } from '../bussinessHour/businessHour.utils';
import Category from '../category/category.model';
import Discount from '../discount/discount.model';
import Service from '../service/service.model';
import ShopCategory from '../shopCategory/shopCategory.model';
import { User } from '../user/user.model';
import { IClient, TUpdateClientProfilePayload } from './client.interface';
import Client from './client.model';
const stripe = new Stripe(config.stripe.stripe_secret_key as string);
const toStripeAmount = (amount: number) => Math.round(amount * 100);
const updateClientProfile = async (
  userId: string,
  payload: TUpdateClientProfilePayload,
) => {
  const { deleteImages = [], newShopImages, ...profileUpdates } = payload;
  const updatePayload: Partial<IClient> = profileUpdates;

  if (deleteImages.length > 0 || (newShopImages?.length ?? 0) > 0) {
    const client = await Client.findOne({ user: userId }).select('shopImages');
    if (!client) {
      throw new AppError(httpStatus.NOT_FOUND, 'Client not found');
    }

    updatePayload.shopImages = [
      ...(client.shopImages || []).filter(
        (image: string) => !deleteImages.includes(image),
      ),
      ...(newShopImages || []),
    ];
  }

  const result = await Client.findOneAndUpdate({ user: userId }, updatePayload, {
    new: true,
    runValidators: true,
  });
  return result;
};

const addShopDetails = async (id: string, payload: Partial<IClient>) => {
  const shop = await Client.findById(id);
  if (!shop) {
    throw new AppError(httpStatus.NOT_FOUND, 'Shop not found');
  }

  const isCategoryExist = await ShopCategory.findOne({
    categoryName: payload.shopCategory,
  });
  if (!isCategoryExist) {
    throw new AppError(httpStatus.NOT_FOUND, 'Shop category not found');
  }

  const result = await Client.findByIdAndUpdate(
    id,
    { ...payload, isShopInfoProvided: true },
    {
      new: true,
      runValidators: true,
    },
  );

  return result;
};

const addBankDetails = async (id: string, payload: Partial<IClient>) => {
  const shop = await await Client.findById(id);

  if (!shop) {
    throw new AppError(httpStatus.NOT_FOUND, 'Shop not found');
  }
  const result = await Client.findByIdAndUpdate(
    id,
    { ...payload, isProfileCompleted: true },
    { new: true, runValidators: true },
  );
  const notificationData = {
    title: 'New Shop Register!',
    message: `A new shop is registered named ${shop.shopName}`,
    receiver: 'admin',
  };
  appEventEmitter.emit('shop.registered', notificationData);
  return result;
};
const getAllClientFromDB = async (query: Record<string, any>) => {
  const totalSales = await Booking.aggregate([
    { $match: REVENUE_BOOKING_MATCH },
    {
      $group: {
        _id: '$shopId',
        totalSales: { $sum: '$totalPrice' },
      },
    },
  ]);

  const salesMap = totalSales.reduce(
    (acc, sale) => {
      acc[sale._id.toString()] = sale.totalSales;
      return acc;
    },
    {} as Record<string, number>,
  );

  const ClientQuery = new QueryBuilder(
    Client.find().select(
      'shopName shopImages totalRating totalRatingCount phoneNumber email location status city user',
    ),
    query,
  )
    .search(['shopName'])
    .fields()
    .filter()
    .paginate()
    .sort();

  const meta = await ClientQuery.countTotal();
  const clients = await ClientQuery.modelQuery;

  const clientIds = clients.map((client) => client._id);
  const now = new Date();
  const activeDiscounts = await Discount.find({
    shop: { $in: clientIds },
    discountStartDate: { $lte: now },
    discountEndDate: { $gte: now },
  }).select('shop discountPercentage');

  const discountMap = activeDiscounts.reduce(
    (acc, discount) => {
      acc[discount.shop.toString()] = discount.discountPercentage;
      return acc;
    },
    {} as Record<string, number>,
  );

  const clientsWithSales = clients.map((client) => {
    const clientId = client._id.toString();
    return {
      ...client.toObject(),
      totalSales: salesMap[clientId] || 0,
      discountPercentage: discountMap[clientId] || 0,
    };
  });

  if (query.sort === 'topSelling') {
    clientsWithSales.sort((a, b) => b.totalSales - a.totalSales);
  }

  return {
    meta,
    result: clientsWithSales,
  };
};

const updateClientStatus = async (id: string, status: string) => {
  const client = await Client.findById(id);
  if (!client) {
    throw new AppError(httpStatus.NOT_FOUND, 'Client not found');
  }
  const session = await Client.startSession();
  session.startTransaction();

  try {
    const result = await Client.findByIdAndUpdate(
      id,
      { status: status },
      { runValidators: true, new: true, session: session },
    );

    if (!result) {
      throw new AppError(httpStatus.NOT_FOUND, 'Client not found');
    }

    const isActive = status === 'active';

    const updateUser = await User.findOneAndUpdate(
      { _id: result.user },
      { isActive: isActive },
      { runValidators: true, new: true, session: session },
    );
    if (!updateUser) {
      throw new AppError(httpStatus.FAILED_DEPENDENCY, 'User not updated');
    }
    await session.commitTransaction();
    session.endSession();
    // in-app + push + e-mail in the owner's language (never blocks the status change)
    notifyShopEvent({
      type: isActive ? 'SHOP_ACTIVATED' : 'SHOP_DEACTIVATED',
      shopId: result._id.toString(),
      shopName: result.shopName,
      dedupeKey: `shop_status_${result._id}_${status}_${Date.now()}`,
      email: true,
      meta: { status },
    }).catch((error) => console.error('Shop status notification failed:', error));
    return result;
  } catch (error) {
    await session.abortTransaction();
    session.endSession();
    throw new AppError(
      httpStatus.SERVICE_UNAVAILABLE,
      'Something went wrong ,try again letter ',
    );
  }
};

const MAX_SHOP_PAGE_SIZE = 100;

const getNearbyShopWithTime = async (
  customerId: string | undefined,
  query: Record<string, any>,
) => {
  const pipeline: any[] = [];

  const isValidCustomerId =
    customerId && mongoose.Types.ObjectId.isValid(customerId);

  if (query.latitude && query.longitude) {
    pipeline.push({
      $geoNear: {
        near: {
          type: 'Point',
          coordinates: [
            parseFloat(query.longitude),
            parseFloat(query.latitude),
          ],
        },
        distanceField: 'distance',
        maxDistance: maxDistanceForShop,
        spherical: true,
      },
    });
  }

  const matchStage: any = {
    status: 'active',
  };

  if (query.shopName) {
    matchStage.shopName = { $regex: query.shopName, $options: 'i' };
  }

  if (query.shopGenderCategory) {
    matchStage.shopGenderCategory = query.shopGenderCategory;
  }

  if (query.shopCategoryId) {
    matchStage.shopCategoryId = new mongoose.Types.ObjectId(
      query.shopCategoryId,
    );
  }

  pipeline.push({ $match: matchStage });

  // Paging only with the new `limit` param; old app builds send `take` and must keep getting all shops
  const pageSize = Number(query.limit);
  const paginate =
    Number.isFinite(pageSize) && pageSize > 0 && pageSize <= MAX_SHOP_PAGE_SIZE;
  const page = Math.max(1, Math.floor(Number(query.page)) || 1);
  const countPromise = paginate
    ? Client.aggregate([...pipeline, { $count: 'total' }])
    : null;

  pipeline.push({
    $addFields: {
      estimatedTime: {
        $cond: {
          if: { $gt: ['$distance', 0] },
          then: { $divide: ['$distance', customerSpeed] },
          else: null,
        },
      },
    },
  });

  if (query.topRated) {
    pipeline.push({
      $addFields: {
        ratingRatio: {
          $cond: {
            if: { $eq: [{ $ifNull: ['$totalRatingCount', 0] }, 0] },
            then: 0,
            else: { $divide: ['$totalRating', '$totalRatingCount'] },
          },
        },
      },
    });

    pipeline.push({
      $sort: { ratingRatio: -1, _id: 1 },
    });
  } else if (query.latitude && query.longitude) {
    pipeline.push({
      $sort: { distance: 1, _id: 1 },
    });
  } else if (paginate) {
    pipeline.push({ $sort: { _id: 1 } }); // stable order across pages
  }

  if (paginate) {
    pipeline.push({ $skip: (page - 1) * pageSize }, { $limit: pageSize });
  }

  if (isValidCustomerId) {
    pipeline.push({
      $lookup: {
        from: 'shopbookmarks',
        let: { shopId: '$_id' },
        pipeline: [
          {
            $match: {
              $expr: {
                $and: [
                  { $eq: ['$shop', '$$shopId'] },
                  {
                    $eq: [
                      '$costumer',
                      new mongoose.Types.ObjectId(customerId),
                    ],
                  },
                ],
              },
            },
          },
        ],
        as: 'bookmarkData',
      },
    });

    pipeline.push({
      $addFields: {
        isBookmark: { $gt: [{ $size: '$bookmarkData' }, 0] },
      },
    });
  } else {
    pipeline.push({
      $addFields: {
        isBookmark: false,
      },
    });
  }

  pipeline.push({
    $project: {
      shopName: 1,
      shopCategoryId: 1,
      distance: 1,
      estimatedTime: 1,
      isBookmark: 1,
      shopImages: 1,
      location: 1,
      totalRating: 1,
      totalRatingCount: 1,
      shopGenderCategory: 1,
      address: 1,
    },
  });

  const result = await Client.aggregate(pipeline);

  const shopIds = result.map((shop) => shop._id);
  const now = new Date();
  const activeDiscounts = await Discount.find({
    shop: { $in: shopIds },
    discountStartDate: { $lte: now },
    discountEndDate: { $gte: now },
  }).select('shop discountPercentage');

  const discountMap = activeDiscounts.reduce(
    (acc, discount) => {
      acc[discount.shop.toString()] = discount.discountPercentage;
      return acc;
    },
    {} as Record<string, number>,
  );

  const shops = result.map((shop) => ({
    ...shop,
    discountPercentage: discountMap[shop._id.toString()] || 0,
  }));

  if (!countPromise) return { result: shops };
  const total = (await countPromise)[0]?.total ?? 0;
  return {
    result: shops,
    meta: {
      page,
      limit: pageSize,
      total,
      totalPage: Math.ceil(total / pageSize),
    },
  };
};
// German currency format, e.g. 5 -> "5,00 €"
const formatEuro = (amount: number | undefined | null) =>
  `${Number(amount ?? 0).toFixed(2).replace('.', ',')} €`;

const getSingleShop = async (id: string) => {
  const currentDay = getCurrentDay();
  const now = new Date();

  const [weekHours, shop] = await Promise.all([
    BusinessHour.find({
      entityId: id,
      entityType: 'Shop',
    })
      .select('day openTime closeTime isClosed')
      .lean(),
    Client.findById(id)
      .populate('shopCategoryId')
      .select(
        'shopImages shopName address location totalRating totalRatingCount _id shopGenderCategory user firstName lastName',
      ),
  ]);

  if (!shop) {
    throw new AppError(httpStatus.NOT_FOUND, 'Shop not found');
  }

  // `businessHour` still returns only today for older app builds
  const businessHours = sortByWeekday(weekHours);
  const businessHour =
    businessHours.find((bh) => bh.day === currentDay) ?? null;

  const [categories, discount] = await Promise.all([
    Category.find({ shop: shop._id })
      .select('categoryName appointmentColor')
      .exec(),
    Discount.findOne({
      shop: id,
      discountStartDate: { $lte: now },
      discountEndDate: { $gte: now },
    }),
  ]);

  const isAllServicesDiscounted = discount?.services === 'all-services';
  const discountedServiceIds = new Set(
    discount?.services instanceof Array
      ? discount.services.map((serviceId) => serviceId.toString())
      : [],
  );
  const services = categories.length
    ? await Service.find({
        category: { $in: categories.map((category) => category._id) },
      })
        .select('category serviceName availableFor durationMinutes price')
        .exec()
    : [];
  const servicesByCategory = new Map<string, typeof services>();

  services.forEach((service) => {
    const categoryId = service.category.toString();
    const categoryServices = servicesByCategory.get(categoryId) || [];
    categoryServices.push(service);
    servicesByCategory.set(categoryId, categoryServices);
  });

  const categoriesWithServices = categories.map((category) => {
    const categoryServices =
      servicesByCategory.get(category._id.toString()) || [];
    const servicesWithDiscount = categoryServices.map((service) => {
      const serviceData = service.toObject();
      delete serviceData.category;
      const isServiceDiscounted =
        isAllServicesDiscounted ||
        discountedServiceIds.has(service._id.toString());

      if (isServiceDiscounted) {
        const discountAmount =
          service.price * (discount!.discountPercentage / 100);
        const discountPrice = service.price - discountAmount;
        return {
          ...serviceData,
          discountPrice,
        };
      }

      return serviceData;
    });

    return {
      ...category.toObject(),
      services: servicesWithDiscount,
    };
  });

  return {
    ...shop.toObject(),
    categories: categoriesWithServices,
    businessHour,
    businessHours,
  };
};

const getShopDetails = async (id: string) => {
  const shop = await Client.findById(id);
  if (!shop) {
    throw new AppError(httpStatus.NOT_FOUND, 'Shop not found');
  }

  return shop;
};

const getPayOnShopData = async (query: Record<string, unknown>) => {
  const shopQuery = new QueryBuilder(
    Client.find().select('shopName payOnShopChargeDueAmount shopImages '),
    query,
  )
    .search(['shopName'])
    .fields()
    .filter()
    .paginate()
    .sort();

  const meta = await shopQuery.countTotal();
  const result = await shopQuery.modelQuery;

  return { meta, result };
};

const payAdminFee = async (profileId: string, payload: any) => {
  if (payload?.paymentMethod && payload.paymentMethod !== 'stripe') {
    throw new AppError(
      httpStatus.BAD_REQUEST,
      'Only Stripe payments are supported',
    );
  }

  return payAdminFeeWithStripe(profileId);
};

const payAdminFeeWithStripe = async (shopId: string) => {
  const shop = await Client.findById(shopId).select(
    'payOnShopChargeDueAmount _id',
  );
  if (!shop) {
    throw new AppError(httpStatus.NOT_FOUND, 'Shop not found');
  }
  if (shop.payOnShopChargeDueAmount < 10) {
    throw new AppError(
      httpStatus.BAD_REQUEST,
      "You can't payment for less then 10",
    );
  }
  const amountInCents = toStripeAmount(shop.payOnShopChargeDueAmount);
  console.log('shop id', shop._id);
  const session = await stripe.checkout.sessions.create({
    payment_method_types: ['card'],
    mode: 'payment',
    line_items: [
      {
        price_data: {
          currency: 'eur',
          product_data: {
            name: `Admin fee`,
          },
          unit_amount: amountInCents,
        },
        quantity: 1,
      },
    ],
    metadata: {
      shopId: shop._id.toString(),
      paymentPurpose: ENUM_PAYMENT_PURPOSE.ADMIN_FEE,
    },
    success_url: `${config.stripe.admin_fee_payment_success_url}`,
    cancel_url: `${config.stripe.payment_cancel_url}`,
  });

  return { url: session.url };
};

const notifyAllShopsForAdminFee = async () => {
  const shops = await Client.find({
    payOnShopChargeDueAmount: { $gt: 100 },
    isDeleted: false,
    status: 'active',
  });

  if (!shops.length) {
    throw new AppError(
      httpStatus.BAD_REQUEST,
      'Shops not found who have admin fee more then 100 eur',
    );
  }

  for (const shop of shops) {
    await notifyShopEvent({
      type: 'ADMIN_FEE_ALERT',
      shopId: shop._id.toString(),
      amount: shop.payOnShopChargeDueAmount,
      entity: 'ADMIN_FEE',
      dedupeKey: `admin_fee_alert_${shop._id}_${Date.now()}`,
      meta: { dueAmount: shop.payOnShopChargeDueAmount },
    });
    console.log(`Notification sent to shop: ${shop.shopName}`);
  }
};

const notifySingleShopsForAdminFee = async (shopId: string) => {
  const shop = await Client.findById(shopId);
  if (!shop) {
    throw new AppError(httpStatus.NOT_FOUND, 'Shop not found');
  }
  await notifyShopEvent({
    type: 'ADMIN_FEE_ALERT',
    shopId: shop._id.toString(),
    amount: shop.payOnShopChargeDueAmount,
    entity: 'ADMIN_FEE',
    dedupeKey: `admin_fee_alert_${shop._id}_${Date.now()}`,
    meta: { dueAmount: shop.payOnShopChargeDueAmount },
  });
  console.log(`Notification sent to shop: ${shop.shopName}`);
};

const deleteClient = async (id: string) => {
  const client = await Client.findById(id);
  if (!client) {
    throw new AppError(httpStatus.NOT_FOUND, 'Shop not found');
  }

  const result = await Client.findByIdAndDelete(id);
  await User.findByIdAndDelete(client.user);
  return result;
};

// Salon settings the owner manages in the app.
const SHOP_SETTINGS_FIELDS = 'showPayOnShopInTransactions';

const getShopSettings = async (shopId: string) => {
  const shop = await Client.findById(shopId).select(SHOP_SETTINGS_FIELDS).lean<{ showPayOnShopInTransactions?: boolean }>();
  if (!shop) throw new AppError(httpStatus.NOT_FOUND, 'Shop not found');
  return { showPayOnShopInTransactions: !!shop.showPayOnShopInTransactions };
};

const updateShopSettings = async (
  shopId: string,
  payload: { showPayOnShopInTransactions?: boolean },
) => {
  const shop = await Client.findByIdAndUpdate(
    shopId,
    { $set: payload },
    { new: true, runValidators: true },
  )
    .select(SHOP_SETTINGS_FIELDS)
    .lean<{ showPayOnShopInTransactions?: boolean }>();
  if (!shop) throw new AppError(httpStatus.NOT_FOUND, 'Shop not found');
  return { showPayOnShopInTransactions: !!shop.showPayOnShopInTransactions };
};

/** B-18: writes off previously accumulated pay-at-salon fees. Idempotent, runs on start-up. */
export const writeOffPayOnShopFees = async () => {
  const result = await Client.updateMany(
    { payOnShopChargeDueAmount: { $ne: 0 } },
    { $set: { payOnShopChargeDueAmount: 0 } },
  );
  if (result.modifiedCount) {
    console.log(`Pay-on-shop fees written off for ${result.modifiedCount} shop(s)`);
  }
};

const ClientServices = {
  getShopSettings,
  updateShopSettings,
  updateClientProfile,
  getAllClientFromDB,
  updateClientStatus,
  getNearbyShopWithTime,
  getSingleShop,
  addShopDetails,
  addBankDetails,
  getShopDetails,
  getPayOnShopData,
  payAdminFee,
  notifyAllShopsForAdminFee,
  notifySingleShopsForAdminFee,
  deleteClient,
};

export default ClientServices;
