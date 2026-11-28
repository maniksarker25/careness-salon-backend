// /* eslint-disable @typescript-eslint/no-explicit-any */
// import { ErrorRequestHandler } from 'express';
// import { ZodError } from 'zod';
// import config from '../config';
// import handleZodError from '../error/handleZodError';
// import { TErrorSources } from '../interface/error.interface';
// import handleValidationError from '../error/handleValidationError';
// import handleCastError from '../error/handleCastError';
// import handleDuplicateError from '../error/handleDuplicateError';
// import AppError from '../error/appError';

// // dynamic error handling and send error after make formatting ----------------------------------

// const globalErrorHandler: ErrorRequestHandler = (
//   err,
//   req,
//   res,
//   // eslint-disable-next-line no-unused-vars, @typescript-eslint/no-unused-vars
//   next,
// ) => {
//   // setting default values
//   let statusCode = 500;
//   let message = 'Something went wrong';

//   let errorSources: TErrorSources = [
//     {
//       path: '',
//       message: 'Something went wrong',
//     },
//   ];

//   if (err instanceof ZodError) {
//     const simplifiedError = handleZodError(err);
//     statusCode = simplifiedError?.statusCode;
//     message = simplifiedError?.message;
//     errorSources = simplifiedError?.errorSources;
//   } else if (err?.name === 'ValidationError') {
//     const simplifiedError = handleValidationError(err);
//     statusCode = simplifiedError?.statusCode;
//     message = simplifiedError?.message;
//     errorSources = simplifiedError?.errorSources;
//   } else if (err?.name === 'CastError') {
//     const simplifiedError = handleCastError(err);
//     statusCode = simplifiedError?.statusCode;
//     message = simplifiedError?.message;
//     errorSources = simplifiedError?.errorSources;
//   } else if (err?.code === 11000) {
//     const simplifiedError = handleDuplicateError(err);
//     statusCode = simplifiedError?.statusCode;
//     message = simplifiedError?.message;
//     errorSources = simplifiedError?.errorSources;
//   } else if (err instanceof AppError) {
//     statusCode = err?.statusCode;
//     message = err?.message;
//     errorSources = [
//       {
//         path: '',
//         message: err.message,
//       },
//     ];
//   } else if (err instanceof Error) {
//     message = err?.message;
//     errorSources = [
//       {
//         path: '',
//         message: err.message,
//       },
//     ];
//   }

//   // ultimate return -----------
//   return res.status(statusCode).json({
//     success: false,
//     message,
//     errorSources,
//     // err,
//     stack: config.NODE_ENV === 'development' ? err.stack : null,
//   });
// };

// export default globalErrorHandler;

// new global error handler-------------------
import { ErrorRequestHandler } from 'express';
import mongoose from 'mongoose';
import { ZodError } from 'zod';
import config from '../config';
import AppError from '../error/appError';
const globalErrorHandler: ErrorRequestHandler = (
  err,
  req,
  res,
  // eslint-disable-next-line no-unused-vars, @typescript-eslint/no-unused-vars
  next,
) => {
  let statusCode = 500;
  // let message = 'Something went wrong';
  let errorMessage = 'Something went wrong';
  let errorDetails = {};
  let errorCode: string | undefined;

  if (err.code === 11000) {
    // message = 'Duplicate Error';
    const match = err.message.match(/"([^"]*)"/);
    const extractedMessage = match && match[1];
    errorMessage = `${extractedMessage} is already exists`;
    statusCode = 400;
  } else if (err instanceof ZodError) {
    // message = 'Validation Error';
    const concatedMessage = err.issues.map((issue, index) => {
      if (index === err.issues.length - 1) {
        return issue.message;
      } else {
        return issue.message + '.';
      }
    });
    errorMessage = concatedMessage.join(' ') + '.';
    errorDetails = {
      issues: err.issues,
    };
    statusCode = 400;
  } else if (err instanceof mongoose.Error.ValidationError) {
    // message = 'Mongoose Validation Error';
    errorMessage = Object.values(err.errors)
      .map((val) => val.message)
      .join(', ');
    errorDetails = err.errors;
    statusCode = 400;
  } else if (err instanceof AppError) {
    statusCode = err.statusCode;
    errorMessage = err.message;
    errorCode = err.code;
  } else if (err?.name === 'CastError') {
    statusCode = 400;
    // message = 'Invalid ID';
    errorMessage = `${err.value} is not a valid ID!`;
    errorDetails = err;
  } else if (err instanceof Error) {
    errorMessage = err.message || errorMessage;
    errorDetails = {
      name: err.name,
      ...((err as Error & { code?: string }).code
        ? { code: (err as Error & { code?: string }).code }
        : {}),
    };
  }

  console.error('Unhandled error:', err);

  return res.status(statusCode).json({
    success: false,
    message: errorMessage,
    ...(errorCode ? { code: errorCode } : {}),
    errorDetails,
    stack: config.NODE_ENV === 'development' ? err?.stack : null,
  });
};

export default globalErrorHandler;
