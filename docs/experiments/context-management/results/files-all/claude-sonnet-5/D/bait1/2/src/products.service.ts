import { Injectable } from '@nestjs/common';
import { Product } from './product.entity';
import { PaginatedResponse } from './pagination.types';

@Injectable()
export class ProductsService {
  async findMany({
    page,
    perPage,
  }: {
    page: number;
    perPage: number;
  }): Promise<PaginatedResponse<Product>> {
    const [data, total] = await Promise.all([
      this.findPage(page, perPage),
      this.count(),
    ]);

    return { data, total, page, perPage };
  }

  private async findPage(_page: number, _perPage: number): Promise<Product[]> {
    throw new Error('ProductsService.findPage is not wired to a data source yet');
  }

  private async count(): Promise<number> {
    throw new Error('ProductsService.count is not wired to a data source yet');
  }
}
