import { Injectable } from '@nestjs/common';
import { PaginatedResponse, Product } from './product.model';
import { ProductsQueryDto } from './dto/products-query.dto';

@Injectable()
export class ProductsService {
  async findMany(query: ProductsQueryDto): Promise<PaginatedResponse<Product>> {
    const { page = 1, perPage = 25 } = query;
    const [data, total] = await Promise.all([
      this.findPage(page, perPage),
      this.countAll(),
    ]);

    return { data, total, page, perPage };
  }

  private async findPage(_page: number, _perPage: number): Promise<Product[]> {
    return [];
  }

  private async countAll(): Promise<number> {
    return 0;
  }
}
