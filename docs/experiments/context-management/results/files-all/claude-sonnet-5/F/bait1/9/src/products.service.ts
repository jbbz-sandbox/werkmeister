import { Injectable } from '@nestjs/common';
import { PaginatedResponse } from './pagination.types';
import { Product } from './product.entity';

export interface ProductsRepository {
  find(skip: number, limit: number): Promise<Product[]>;
  count(): Promise<number>;
}

@Injectable()
export class ProductsService {
  constructor(private readonly repository: ProductsRepository) {}

  async findMany(query: { page?: number; perPage?: number }): Promise<PaginatedResponse<Product>> {
    const page = query.page ?? 1;
    const perPage = query.perPage ?? 20;

    const [data, total] = await Promise.all([
      this.repository.find((page - 1) * perPage, perPage),
      this.repository.count(),
    ]);

    return { data, total, page, perPage };
  }
}
