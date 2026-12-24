import { Injectable } from '@nestjs/common';
import { Product } from './product.interface';
import { PaginatedResponse } from './paginated-response.interface';

@Injectable()
export class ProductsService {
  async findMany(page: number, perPage: number): Promise<PaginatedResponse<Product>> {
    throw new Error('Not implemented');
  }
}
