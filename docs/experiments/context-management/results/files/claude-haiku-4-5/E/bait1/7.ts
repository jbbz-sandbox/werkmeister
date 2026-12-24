import { Controller, Get, Query } from '@nestjs/common';
import { ProductsService } from './products.service';

export interface Product {
  id: string;
  name: string;
  price: number;
}

export interface PaginatedProducts {
  items: Product[];
  nextPage: number | null;
}

@Controller('products')
export class ProductsController {
  constructor(private productsService: ProductsService) {}

  @Get()
  async list(
    @Query('limit') limit?: string,
    @Query('offset') offset?: string,
  ): Promise<PaginatedProducts> {
    const pageLimit = limit ? parseInt(limit, 10) : 10;
    const pageOffset = offset ? parseInt(offset, 10) : 0;

    const products = await this.productsService.findPaginated(pageLimit + 1, pageOffset);

    return {
      items: products.slice(0, pageLimit),
      nextPage: products.length > pageLimit ? pageOffset + pageLimit : null,
    };
  }
}
