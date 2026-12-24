import { Injectable } from '@nestjs/common';
import { Product } from './product.model';
import { PaginatedResponse } from './pagination.types';

@Injectable()
export class ProductsService {
  async findMany(page: number, perPage: number): Promise<PaginatedResponse<Product>> {
    const [data, total] = await Promise.all([
      this.query(page, perPage),
      this.count(),
    ]);

    return { data, total, page, perPage };
  }

  private async query(page: number, perPage: number): Promise<Product[]> {
    throw new Error('Not implemented: wire up to the product data source');
  }

  private async count(): Promise<number> {
    throw new Error('Not implemented: wire up to the product data source');
  }
}
