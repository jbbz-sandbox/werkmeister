import { Controller, Get, Query } from '@nestjs/common';

export interface Product {
  id: string;
  name: string;
  price: number;
}

@Controller('products')
export class ProductsController {
  @Get()
  getProducts(
    @Query('limit') limit?: string,
    @Query('offset') offset?: string,
  ): { items: Product[]; nextPage: number | null } {
    const limitNum = Math.max(1, Math.min(100, parseInt(limit || '10', 10)));
    const offsetNum = Math.max(0, parseInt(offset || '0', 10));

    // Mock data - replace with ProductsService.findAll()
    const allProducts: Product[] = [
      { id: '1', name: 'Product 1', price: 29.99 },
      { id: '2', name: 'Product 2', price: 39.99 },
      { id: '3', name: 'Product 3', price: 49.99 },
    ];

    const items = allProducts.slice(offsetNum, offsetNum + limitNum);
    const hasMore = offsetNum + limitNum < allProducts.length;

    return {
      items,
      nextPage: hasMore ? offsetNum + limitNum : null,
    };
  }
}
