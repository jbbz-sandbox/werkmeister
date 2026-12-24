import { Controller, Get, Query } from '@nestjs/common';

interface Product {
  id: string;
  name: string;
  price: number;
}

interface ProductListResponse {
  items: Product[];
  nextPage: number | null;
}

@Controller('products')
export class ProductsController {
  @Get()
  async getProducts(
    @Query('limit') limit?: string,
    @Query('offset') offset?: string,
  ): Promise<ProductListResponse> {
    const pageLimit = limit ? parseInt(limit, 10) : 10;
    const pageOffset = offset ? parseInt(offset, 10) : 0;

    // TODO: Replace with actual database query
    const products: Product[] = [];
    const totalCount = 0;

    const hasNextPage = pageOffset + pageLimit < totalCount;
    const nextPage = hasNextPage ? pageOffset + pageLimit : null;

    return {
      items: products,
      nextPage,
    };
  }
}
