import { Injectable } from '@nestjs/common';
import { Product } from './products.controller';

const PRODUCTS: Product[] = [];

@Injectable()
export class ProductsService {
  findAll(page: number, perPage: number): { data: Product[]; total: number } {
    const start = (page - 1) * perPage;
    return {
      data: PRODUCTS.slice(start, start + perPage),
      total: PRODUCTS.length,
    };
  }
}
