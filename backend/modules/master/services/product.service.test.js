//product.service.test.js//
jest.mock('../models', () => {
  const mockProduct = {
    find: jest.fn().mockReturnValue({ select: jest.fn().mockReturnValue({ lean: jest.fn().mockResolvedValue([]) }) }),
    findOne: jest.fn(),
    findById: jest.fn(),
    create: jest.fn(),
    findByIdAndUpdate: jest.fn(),
  };
  const mockCategory = {
    findById: jest.fn(),
  };
  return { Product: mockProduct, Category: mockCategory };
});

jest.mock('../../order/models', () => {
  return {
    SalesOrderBooking: {
      updateMany: jest.fn(),
    }
  };
});

jest.mock('../../../core/utils/logger', () => ({
  info: jest.fn(),
  error: jest.fn(),
}));

const { Product } = require('../models');
const { SalesOrderBooking } = require('../../order/models');
const productService = require('./product.service');

describe('ProductService', () => {
  const validProductId = '507f1f77bcf86cd799439011';
  const otherValidProductId = '507f1f77bcf86cd799439012';

  beforeEach(() => {
    jest.clearAllMocks();
  });

  describe('create', () => {
    it('throws badRequest error if a product with the same name already exists in the same category', async () => {
      Product.findOne.mockResolvedValue({
        _id: 'existing-id',
        productName: 'Existing Product',
        category: 'cat-id',
      });

      await expect(
        productService.create({ productName: 'Existing Product', category: 'cat-id' })
      ).rejects.toThrow('This product already exists in the selected category.');

      expect(Product.findOne).toHaveBeenCalled();
      expect(Product.create).not.toHaveBeenCalled();
    });

    it('creates product successfully if no duplicate exists', async () => {
      Product.findOne.mockResolvedValue(null);
      Product.create.mockResolvedValue({
        _id: validProductId,
        productName: 'New Product',
        category: 'cat-id',
        client: 'client-id',
      });

      const result = await productService.create({ productName: 'New Product', category: 'cat-id', client: 'client-id' }, 'user-id');

      expect(Product.findOne).toHaveBeenCalled();
      expect(Product.create).toHaveBeenCalledWith(expect.objectContaining({
        productName: 'New Product',
        category: 'cat-id',
        client: 'client-id',
        createdBy: 'user-id',
        updatedBy: 'user-id',
      }));
      expect(result._id).toBe(validProductId);
    });
  });

  describe('update', () => {
    it('throws badRequest error if updated name and category matches another existing product', async () => {
      Product.findById.mockResolvedValue({
        _id: validProductId,
        productName: 'Old Name',
        category: 'cat-id',
      });
      Product.findOne.mockResolvedValue({
        _id: otherValidProductId,
        productName: 'Duplicate Name',
        category: 'cat-id',
      });

      await expect(
        productService.update(validProductId, { productName: 'Duplicate Name', category: 'cat-id' })
      ).rejects.toThrow('This product already exists in the selected category.');

      expect(Product.findById).toHaveBeenCalledWith(validProductId);
      expect(Product.findOne).toHaveBeenCalled();
      expect(Product.findByIdAndUpdate).not.toHaveBeenCalled();
    });

    it('updates product successfully and keeps order transactions independent', async () => {
      Product.findById.mockResolvedValue({
        _id: validProductId,
        productName: 'Old Name',
        category: 'cat-id',
      });
      Product.findOne.mockResolvedValue(null);
      
      const mockUpdatedDoc = {
        _id: validProductId,
        productName: 'Updated Name',
        category: 'cat-id',
        size: '10 x 5',
      };
      
      Product.findByIdAndUpdate.mockResolvedValue(mockUpdatedDoc);

      const result = await productService.update(validProductId, { productName: 'Updated Name', size: '10 x 5' }, 'user-id');

      expect(Product.findById).toHaveBeenCalledWith(validProductId);
      expect(Product.findOne).toHaveBeenCalled();
      expect(Product.findByIdAndUpdate).toHaveBeenCalledWith(
        validProductId,
        expect.objectContaining({ productName: 'Updated Name', size: '10 x 5' }),
        expect.any(Object)
      );
      
      expect(SalesOrderBooking.updateMany).not.toHaveBeenCalled();
      expect(result.size).toBe('10 x 5');
    });
  });
});
