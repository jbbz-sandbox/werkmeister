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

const PRODUCTS: Product[] = [];

@Injectable()
export class ProductsService {
  async findMany(page: number, perPage: number): Promise<PaginatedResponse<Product>> {
    const start = (page - 1) * perPage;
    return {
      data: PRODUCTS.slice(start, start + perPage),
      total: PRODUCTS.length,
      page,
      perPage,
    };
  }
}
