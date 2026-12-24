import { Injectable } from '@nestjs/common';

export interface Product {
  id: string;
  name: string;
  price: number;
}

@Injectable()
export class ProductsService {
  private readonly products: Product[] = [];

  async findAll(page: number, perPage: number): Promise<{ data: Product[]; total: number }> {
    const start = (page - 1) * perPage;
    const data = this.products.slice(start, start + perPage);
    return { data, total: this.products.length };
  }
}
