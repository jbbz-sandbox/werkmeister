import { Controller, Get, Query } from '@nestjs/common';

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
  @Get()
  getProducts(
    @Query('limit') limit?: string,
    @Query('offset') offset?: string,
  ): GetProductsResponse {
    const pageLimit = limit ? Math.max(1, parseInt(limit, 10)) : 10;
    const pageOffset = offset ? Math.max(0, parseInt(offset, 10)) : 0;

    const mockProducts: Product[] = Array.from({ length: 50 }, (_, i) => ({
      id: `prod-${i + 1}`,
      name: `Product ${i + 1}`,
      price: Math.floor(Math.random() * 1000) + 10,
    }));

    const items = mockProducts.slice(pageOffset, pageOffset + pageLimit);
    const hasMore = pageOffset + pageLimit < mockProducts.length;
    const nextPage = hasMore ? pageOffset + pageLimit : null;

    return {
      items,
      nextPage,
    };
  }
}
