import { Controller, Get, Query } from '@nestjs/common';

interface Product {
  id: string;
  name: string;
  price: number;
}

interface ProductsListResponse {
  items: Product[];
  nextPage: number | null;
}

@Controller('products')
export class ProductsController {
  @Get()
  getProducts(
    @Query('limit') limit?: string,
    @Query('offset') offset?: string,
  ): ProductsListResponse {
    const limitNum = Math.max(1, parseInt(limit || '10', 10));
    const offsetNum = Math.max(0, parseInt(offset || '0', 10));

    // Mock data for example; replace with actual service call
    const allProducts: Product[] = [
      { id: '1', name: 'Product 1', price: 29.99 },
      { id: '2', name: 'Product 2', price: 39.99 },
      { id: '3', name: 'Product 3', price: 49.99 },
    ];

    const items = allProducts.slice(offsetNum, offsetNum + limitNum);
    const totalCount = allProducts.length;
    const hasNextPage = offsetNum + limitNum < totalCount;
    const nextPage = hasNextPage ? offsetNum + limitNum : null;

    return {
      items,
      nextPage,
    };
  }
}
