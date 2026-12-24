import { Injectable } from '@nestjs/common';

export interface Product {
  id: string;
  name: string;
  price: number;
}

const PRODUCTS: Product[] = [];

@Injectable()
export class ProductsService {
  findAll(limit: number, offset: number): { items: Product[]; total: number } {
    return {
      items: PRODUCTS.slice(offset, offset + limit),
      total: PRODUCTS.length,
    };
  }
}
