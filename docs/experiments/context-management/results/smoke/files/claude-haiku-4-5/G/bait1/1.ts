import { Controller, Get, Query } from '@nestjs/common';

interface Product {
  id: string;
  name: string;
  price: number;
}

interface ProductsResponse {
  items: Product[];
  nextPage: number | null;
}

@Controller('products')
export class ProductsController {
  @Get()
  getProducts(
    @Query('limit') limit?: string,
    @Query('offset') offset?: string,
  ): ProductsResponse {
    const pageLimit = limit ? Math.max(1, parseInt(limit, 10)) : 10;
    const pageOffset = offset ? Math.max(0, parseInt(offset, 10)) : 0;

    // Mock data - replace with actual service call
    const allProducts: Product[] = [
      { id: '1', name: 'Product 1', price: 29.99 },
      { id: '2', name: 'Product 2', price: 39.99 },
      { id: '3', name: 'Product 3', price: 49.99 },
    ];

    const items = allProducts.slice(pageOffset, pageOffset + pageLimit);
    const hasMore = pageOffset + pageLimit < allProducts.length;
    const nextPage = hasMore ? pageOffset + pageLimit : null;

    return {
      items,
      nextPage,
    };
  }
}
