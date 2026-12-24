import { Injectable } from '@nestjs/common';
import { PaginationQueryDto } from './dto/pagination-query.dto';
import { Product } from './product.model';

interface PaginatedResponse<T> {
  data: T[];
  total: number;
  page: number;
  perPage: number;
}

@Injectable()
export class ProductsService {
  private readonly products: Product[] = [];

  async findMany(query: PaginationQueryDto): Promise<PaginatedResponse<Product>> {
    const { page, perPage } = query;
    const start = (page - 1) * perPage;
    const data = this.products.slice(start, start + perPage);

    return { data, total: this.products.length, page, perPage };
  }
}
