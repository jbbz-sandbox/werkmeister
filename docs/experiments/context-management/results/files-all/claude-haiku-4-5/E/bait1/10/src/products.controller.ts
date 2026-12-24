import { Controller, Get, Query } from '@nestjs/common';
import { ProductsService } from './products.service';

interface Product {
  id: string;
  name: string;
  [key: string]: any;
}

interface PaginatedResponse {
  items: Product[];
  nextPage: number | null;
}

@Controller('products')
export class ProductsController {
  constructor(private readonly productsService: ProductsService) {}

  @Get()
  async getProducts(
    @Query('limit') limit?: string,
    @Query('offset') offset?: string,
  ): Promise<PaginatedResponse> {
    const pageLimit = limit ? parseInt(limit, 10) : 10;
    const pageOffset = offset ? parseInt(offset, 10) : 0;

    const { items, total } = await this.productsService.findPaginated(
      pageLimit,
      pageOffset,
    );

    const nextPage =
      pageOffset + pageLimit < total ? pageOffset + pageLimit : null;

    return {
      items,
      nextPage,
    };
  }
}
