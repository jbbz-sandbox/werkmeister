import { Controller, Get, Query } from '@nestjs/common';
import { ProductsService } from './products.service';

interface Product {
  id: string;
  name: string;
  price: number;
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
    @Query('limit') limit: string = '10',
    @Query('offset') offset: string = '0',
  ): Promise<PaginatedResponse> {
    const pageLimit = Math.max(1, parseInt(limit, 10) || 10);
    const pageOffset = Math.max(0, parseInt(offset, 10) || 0);

    const items = await this.productsService.findProducts(pageLimit, pageOffset);
    const totalCount = await this.productsService.count();

    const nextOffset = pageOffset + pageLimit;
    const nextPage = nextOffset < totalCount ? nextOffset : null;

    return {
      items,
      nextPage,
    };
  }
}
