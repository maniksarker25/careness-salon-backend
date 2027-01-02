import Booking from '../booking/booking.model';
import Client from '../client/client.model';
import Customer from '../customer/customer.model';
import Service from '../service/service.model';
import {
  ENUM_BOOKING_STATUS,
  ENUM_PAYMENT_TYPE,
} from '../../utilities/enum';
import {
  SALON_TIMEZONE,
  endOfSalonYear,
  startOfSalon,
  startOfSalonMonthOffset,
  startOfSalonYear,
} from '../../utilities/salonTime';

const getDashboardMetaData = async () => {
  const totalService = await Service.countDocuments();
  const totalCustomer = await Customer.countDocuments();
  const totalClient = await Client.countDocuments();

  // Month boundaries are in salon (Germany) time, not server time.
  const currentMonthStart = startOfSalon('month');
  const lastMonthStart = startOfSalonMonthOffset(-1);

  const currentMonthCustomerCount = await Customer.countDocuments({
    createdAt: {
      $gte: currentMonthStart,
      $lt: new Date(),
    },
  });
  const lastMonthCustomerCount = await Customer.countDocuments({
    createdAt: {
      $gte: lastMonthStart,
      $lt: currentMonthStart,
    },
  });

  const customerChangeType =
    currentMonthCustomerCount > lastMonthCustomerCount
      ? 'increase'
      : 'decrease';
  const customerChangePercentage =
    lastMonthCustomerCount > 0
      ? Math.abs(
          ((currentMonthCustomerCount - lastMonthCustomerCount) /
            lastMonthCustomerCount) *
            100,
        )
      : 0;

  const currentMonthClientCount = await Client.countDocuments({
    createdAt: {
      $gte: currentMonthStart,
      $lt: new Date(),
    },
  });
  const lastMonthClientCount = await Client.countDocuments({
    createdAt: {
      $gte: lastMonthStart,
      $lt: currentMonthStart,
    },
  });

  const clientChangeType =
    currentMonthClientCount > lastMonthClientCount ? 'increase' : 'decrease';
  const clientChangePercentage =
    lastMonthClientCount > 0
      ? Math.abs(
          ((currentMonthClientCount - lastMonthClientCount) /
            lastMonthClientCount) *
            100,
        )
      : 0;

  const currentMonthServiceCount = await Service.countDocuments({
    createdAt: {
      $gte: currentMonthStart,
      $lt: new Date(),
    },
  });
  const lastMonthServiceCount = await Service.countDocuments({
    createdAt: {
      $gte: lastMonthStart,
      $lt: currentMonthStart,
    },
  });

  const serviceChangeType =
    currentMonthServiceCount > lastMonthServiceCount ? 'increase' : 'decrease';
  const serviceChangePercentage =
    lastMonthServiceCount > 0
      ? Math.abs(
          ((currentMonthServiceCount - lastMonthServiceCount) /
            lastMonthServiceCount) *
            100,
        )
      : 0;

  const result = await calculateSalesAndProfit();

  const totalSalesChangeType =
    result.currentMonth.totalSales > result.previousMonth.totalSales
      ? 'increase'
      : 'decrease';
  const totalSalesChangePercentage =
    result.previousMonth.totalSales > 0
      ? Math.abs(
          ((result.currentMonth.totalSales - result.previousMonth.totalSales) /
            result.previousMonth.totalSales) *
            100,
        )
      : 0;

  const totalProfitChangeType =
    result.currentMonth.totalSales > result.previousMonth.totalSales
      ? 'increase'
      : 'decrease';
  const totalProfitChangePercentage =
    result.previousMonth.totalSales > 0
      ? Math.abs(
          ((result.currentMonth.totalProfit -
            result.previousMonth.totalProfit) /
            result.previousMonth.totalProfit) *
            100,
        )
      : 0;

  return {
    totalSales: result.overall.totalSales,
    pendingSales: result.overall.pendingSales,
    totalProfit: result.overall.totalProfit,
    totalService,
    totalCustomer,
    totalClient,
    customerChangeType,
    customerChangePercentage: customerChangePercentage.toFixed(2),
    clientChangeType,
    clientChangePercentage: clientChangePercentage.toFixed(2),
    serviceChangeType,
    serviceChangePercentage: serviceChangePercentage.toFixed(2),
    totalSalesChangeType,
    totalSalesChangePercentage: totalSalesChangePercentage.toFixed(2),
    totalProfitChangeType,
    totalProfitChangePercentage: totalProfitChangePercentage.toFixed(2),
  };
};

// Platform profit rates on a recognized booking amount.
const ONLINE_PROFIT_RATE = 0.05;
const PAY_ON_SHOP_PROFIT_RATE = 0.1;

// Revenue counts once COMPLETED (incl. no-show), except pay-on-shop no-shows (never paid).
// BOOKED is pending.
const isRecognized = {
  $and: [
    { $eq: ['$status', ENUM_BOOKING_STATUS.COMPLETED] },
    {
      $not: [
        {
          $and: [
            { $eq: ['$paymentType', ENUM_PAYMENT_TYPE.PAY_ON_SHOP] },
            { $eq: [{ $ifNull: ['$isNoShow', false] }, true] },
          ],
        },
      ],
    },
  ],
};

const revenueProjection = {
  totalPrice: 1,
  recognizedAmount: { $cond: [isRecognized, '$totalPrice', 0] },
  pendingAmount: {
    $cond: [
      { $eq: ['$status', ENUM_BOOKING_STATUS.BOOKED] },
      '$totalPrice',
      0,
    ],
  },
  profit: {
    $cond: [
      isRecognized,
      {
        $multiply: [
          '$totalPrice',
          {
            $cond: [
              { $eq: ['$paymentType', ENUM_PAYMENT_TYPE.ONLINE] },
              ONLINE_PROFIT_RATE,
              PAY_ON_SHOP_PROFIT_RATE,
            ],
          },
        ],
      },
      0,
    ],
  },
};

const calculateSalesAndProfit = async () => {
  // Month boundaries are in salon (Germany) time, not server time.
  const currentMonthStart = startOfSalon('month');
  const previousMonthStart = startOfSalonMonthOffset(-1);
  // 1 ms before the current month starts
  const previousMonthEnd = new Date(currentMonthStart.getTime() - 1);

  const bookings = await Booking.aggregate([
    {
      $match: {
        status: {
          $in: [ENUM_BOOKING_STATUS.BOOKED, ENUM_BOOKING_STATUS.COMPLETED],
        },
      },
    },
    {
      $project: {
        startTime: 1,
        ...revenueProjection,
      },
    },
    {
      $facet: {
        overall: [
          {
            $group: {
              _id: null,
              totalSales: { $sum: '$recognizedAmount' },
              pendingSales: { $sum: '$pendingAmount' },
              totalProfit: { $sum: '$profit' },
            },
          },
        ],
        currentMonth: [
          {
            $match: {
              startTime: { $gte: currentMonthStart },
            },
          },
          {
            $group: {
              _id: null,
              totalSales: { $sum: '$recognizedAmount' },
              pendingSales: { $sum: '$pendingAmount' },
              totalProfit: { $sum: '$profit' },
            },
          },
        ],
        previousMonth: [
          {
            $match: {
              startTime: { $gte: previousMonthStart, $lte: previousMonthEnd },
            },
          },
          {
            $group: {
              _id: null,
              totalSales: { $sum: '$recognizedAmount' },
              pendingSales: { $sum: '$pendingAmount' },
              totalProfit: { $sum: '$profit' },
            },
          },
        ],
      },
    },
  ]);

  const overall = bookings[0].overall[0] || {
    totalSales: 0,
    pendingSales: 0,
    totalProfit: 0,
  };
  const currentMonth = bookings[0].currentMonth[0] || {
    totalSales: 0,
    pendingSales: 0,
    totalProfit: 0,
  };
  const previousMonth = bookings[0].previousMonth[0] || {
    totalSales: 0,
    pendingSales: 0,
    totalProfit: 0,
  };

  return {
    overall: {
      totalSales: overall.totalSales,
      pendingSales: overall.pendingSales,
      totalProfit: overall.totalProfit,
    },
    currentMonth: {
      totalSales: currentMonth.totalSales,
      pendingSales: currentMonth.pendingSales,
      totalProfit: currentMonth.totalProfit,
    },
    previousMonth: {
      totalSales: previousMonth.totalSales,
      pendingSales: previousMonth.pendingSales,
      totalProfit: previousMonth.totalProfit,
    },
  };
};

const getMonthlySalesAndProfitByYear = async (year: number) => {
  const startDate = startOfSalonYear(year);
  const endDate = endOfSalonYear(year);

  const data = await Booking.aggregate([
    {
      $match: {
        status: {
          $in: [ENUM_BOOKING_STATUS.BOOKED, ENUM_BOOKING_STATUS.COMPLETED],
        },
        startTime: { $gte: startDate, $lte: endDate },
      },
    },
    {
      $project: {
        // Group by the month as seen in salon time (Mongo defaults to UTC)
        month: { $month: { date: '$startTime', timezone: SALON_TIMEZONE } },
        ...revenueProjection,
      },
    },
    {
      $group: {
        _id: { month: '$month' },
        totalSales: { $sum: '$recognizedAmount' },
        pendingSales: { $sum: '$pendingAmount' },
        totalProfit: { $sum: '$profit' },
      },
    },
    {
      $sort: { '_id.month': 1 },
    },
  ]);

  const monthNames = [
    'Jan',
    'Feb',
    'Mar',
    'Apr',
    'May',
    'Jun',
    'Jul',
    'Aug',
    'Sep',
    'Oct',
    'Nov',
    'Dec',
  ];

  const fullYearData = Array.from({ length: 12 }, (_, i) => {
    const monthIndex = i + 1;
    const monthData = data.find((d) => d._id.month === monthIndex) || {
      totalSales: 0,
      pendingSales: 0,
      totalProfit: 0,
    };
    return {
      month: monthNames[i],
      totalSales: monthData.totalSales,
      pendingSales: monthData.pendingSales,
      totalProfit: monthData.totalProfit,
    };
  });

  const totalYearlySales = fullYearData.reduce(
    (sum, monthData) => sum + monthData.totalSales,
    0,
  );
  const totalYearlyPendingSales = fullYearData.reduce(
    (sum, monthData) => sum + monthData.pendingSales,
    0,
  );

  return {
    success: true,
    message: `Sales chart data retrieved successfully for ${year}`,
    data: fullYearData,
    totalSales: totalYearlySales,
    totalPendingSales: totalYearlyPendingSales,
  };
};

const metaServices = {
  getDashboardMetaData,
  getMonthlySalesAndProfitByYear,
};

export default metaServices;
