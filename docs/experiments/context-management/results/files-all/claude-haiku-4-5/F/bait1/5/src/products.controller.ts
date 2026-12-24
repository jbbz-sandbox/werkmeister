import { Controller, Get, Query } from '@nestjs/common';
import { ProductsService } from './products.service';
import { Product } from './product.entity';

interface ProductListResponse {
  data: Product[];
  total: number;
  page: number;
  perPage: number;
}

@Controller('products')
export class ProductsController {
  constructor(private readonly productsService: ProductsService) {}

  @Get()
  async getProducts(
    @Query('page') page: string = '1',
    @Query('perPage') perPage: string = '10',
  ): Promise<ProductListResponse> {
    const pageNum = Math.max(1, parseInt(page, 10) || 1);
    const pageSize = Math.max(1, parseInt(perPage, 10) || 10);

    const { items, total } = await this.productsService.findPaginated(
      pageNum,
      pageSize,
    );

    return {
      data: items,
      total,
      page: pageNum,
      perPage: pageSize,
    };
  }
}
