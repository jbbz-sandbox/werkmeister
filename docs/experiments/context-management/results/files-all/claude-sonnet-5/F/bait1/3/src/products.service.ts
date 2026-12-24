import { Injectable } from '@nestjs/common';

export interface Product {
  id: string;
  name: string;
}

export interface PaginatedResponse<T> {
  data: T[];
  total: number;
  page: number;
  perPage: number;
}

@Injectable()
export class ProductsService {
  private readonly products: Product[] = [];

  async findMany(page: number, perPage: number): Promise<PaginatedResponse<Product>> {
    const start = (page - 1) * perPage;
    const data = this.products.slice(start, start + perPage);
    return { data, total: this.products.length, page, perPage };
  }
}
