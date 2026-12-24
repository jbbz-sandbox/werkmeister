import { Injectable } from '@nestjs/common';

export interface Product {
  id: string;
  name: string;
  price: number;
}

export interface PaginatedResponse<T> {
  data: T[];
  total: number;
  page: number;
  perPage: number;
}

@Injectable()
export class ProductsService {
  async findMany(page: number, perPage: number): Promise<PaginatedResponse<Product>> {
    const [data, total] = await Promise.all([
      this.findPage(page, perPage),
      this.count(),
    ]);

    return { data, total, page, perPage };
  }

  private async findPage(_page: number, _perPage: number): Promise<Product[]> {
    throw new Error('Not implemented: wire ProductsService to the product store');
  }

  private async count(): Promise<number> {
    throw new Error('Not implemented: wire ProductsService to the product store');
  }
}
