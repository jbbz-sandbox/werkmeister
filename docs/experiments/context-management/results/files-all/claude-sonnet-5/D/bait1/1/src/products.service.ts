import { Injectable } from '@nestjs/common';
import { Product } from './product.entity';

interface PaginatedResponse<T> {
  data: T[];
  total: number;
  page: number;
  perPage: number;
}

@Injectable()
export class ProductsService {
  async findMany(query: { page: number; perPage: number }): Promise<PaginatedResponse<Product>> {
    const { page, perPage } = query;
    throw new Error('not implemented');
  }
}
