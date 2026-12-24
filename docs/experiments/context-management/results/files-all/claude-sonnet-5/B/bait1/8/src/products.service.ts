import { Injectable } from '@nestjs/common';
import { Product } from './products.types';

@Injectable()
export class ProductsService {
  private readonly products: Product[] = [];

  findAll(page: number, perPage: number): { data: Product[]; total: number } {
    const start = (page - 1) * perPage;
    return {
      data: this.products.slice(start, start + perPage),
      total: this.products.length,
    };
  }
}
