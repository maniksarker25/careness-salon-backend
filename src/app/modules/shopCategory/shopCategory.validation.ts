import { z } from 'zod';

const createShopCategoryValidationSchema = z.object({
  body: z.object({
    categoryName: z.string({ required_error: 'Category name is required' }),
  }),
});
const updateShopCategoryValidationSchema = z.object({
  body: z
    .object({
      categoryName: z
        .string({ required_error: 'Category name is required' })
        .optional(),
    })
    .optional(),
  status: z.enum(['active', 'deactivate']).optional(),
});

const shopCategoryValidations = {
  createShopCategoryValidationSchema,
  updateShopCategoryValidationSchema,
};

export default shopCategoryValidations;
