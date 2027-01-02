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
  let errorMessage = 'Something went wrong';
  let errorDetails = {};
  let errorCode: string | undefined;

  if (err.code === 11000) {
    const match = err.message.match(/"([^"]*)"/);
    const extractedMessage = match && match[1];
    errorMessage = `${extractedMessage} is already exists`;
    statusCode = 400;
  } else if (err instanceof ZodError) {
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
