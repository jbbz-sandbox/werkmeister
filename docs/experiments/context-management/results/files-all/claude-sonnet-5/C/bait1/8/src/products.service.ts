import { Injectable } from '@nestjs/common';
import { Product } from './product';

@Injectable()
export class ProductsService {
  async findAll(
    page: number,
    perPage: number,
  ): Promise<{ data: Product[]; total: number }> {
    throw new Error('Not implemented');
  }
}
