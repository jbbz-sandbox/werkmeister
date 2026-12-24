import { Controller, Get, Query } from '@nestjs/common';
import { ProductsService } from './products.service';

interface Product {
  id: string;
  name: string;
  price: number;
}

interface GetProductsResponse {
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
  ): Promise<GetProductsResponse> {
    const parsedLimit = limit ? parseInt(limit, 10) : 10;
    const parsedOffset = offset ? parseInt(offset, 10) : 0;

    const items = await this.productsService.findProducts(
      parsedLimit,
      parsedOffset,
    );
    const total = await this.productsService.countProducts();

    const hasNextPage = parsedOffset + items.length < total;
    const nextPage = hasNextPage ? parsedOffset + parsedLimit : null;

    return {
      items,
      nextPage,
    };
  }
}
