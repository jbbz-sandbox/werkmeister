import { Controller, Get, Query } from '@nestjs/common';

interface Product {
  id: string;
  name: string;
  [key: string]: any;
}

interface GetProductsResponse {
  items: Product[];
  nextPage: number | null;
}

@Controller('products')
export class ProductsController {
  @Get()
  getProducts(
    @Query('limit') limit?: string,
    @Query('offset') offset?: string,
  ): GetProductsResponse {
    const pageLimit = limit ? parseInt(limit, 10) : 10;
    const pageOffset = offset ? parseInt(offset, 10) : 0;

    // TODO: fetch products from service with limit/offset pagination
    const products: Product[] = [];
    const hasMore = false; // set based on total count vs. offset + limit

    return {
      items: products,
      nextPage: hasMore ? pageOffset + pageLimit : null,
    };
  }
}
