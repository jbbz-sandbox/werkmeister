import { Controller, Get, Query } from '@nestjs/common';

interface Product {
  id: number;
  name: string;
  price: number;
}

interface GetProductsResponse {
  items: Product[];
  nextPage: number | null;
}

@Controller('products')
export class ProductsController {
  private products: Product[] = [
    { id: 1, name: 'Product 1', price: 10 },
    { id: 2, name: 'Product 2', price: 20 },
    { id: 3, name: 'Product 3', price: 30 },
    { id: 4, name: 'Product 4', price: 40 },
    { id: 5, name: 'Product 5', price: 50 },
  ];

  @Get()
  getProducts(
    @Query('limit') limit?: string,
    @Query('offset') offset?: string,
  ): GetProductsResponse {
    const pageLimit = limit ? Math.max(1, parseInt(limit)) : 10;
    const pageOffset = offset ? Math.max(0, parseInt(offset)) : 0;

    const items = this.products.slice(pageOffset, pageOffset + pageLimit);
    const hasMore = pageOffset + pageLimit < this.products.length;
    const nextPage = hasMore ? pageOffset + pageLimit : null;

    return {
      items,
      nextPage,
    };
  }
}
