import { Controller, Get, Query } from '@nestjs/common';
import { ProductsService } from './products.service';

export interface Product {
  id: number;
  name: string;
  price: number;
  description?: string;
}

export interface PaginatedProducts {
  items: Product[];
  nextPage: number | null;
}

@Controller('products')
export class ProductsController {
  constructor(private readonly productsService: ProductsService) {}

  @Get()
  async list(
    @Query('limit') limit?: string,
    @Query('offset') offset?: string,
  ): Promise<PaginatedProducts> {
    const pageLimit = limit ? Math.max(1, parseInt(limit, 10)) : 10;
    const pageOffset = offset ? Math.max(0, parseInt(offset, 10)) : 0;

    const items = await this.productsService.findPaginated(pageLimit, pageOffset);
    const totalCount = await this.productsService.count();

    const nextOffset = pageOffset + pageLimit;
    const nextPage = nextOffset < totalCount ? nextOffset : null;

    return {
      items,
      nextPage,
    };
  }
}
