import { Controller, Get, Query } from '@nestjs/common';

interface Product {
  id: number;
  name: string;
  price: number;
}

@Controller('products')
export class ProductsController {
  private products: Product[] = [
    { id: 1, name: 'Laptop', price: 1299.99 },
    { id: 2, name: 'Mouse', price: 29.99 },
    { id: 3, name: 'Keyboard', price: 89.99 },
    { id: 4, name: 'Monitor', price: 349.99 },
    { id: 5, name: 'Headphones', price: 199.99 },
  ];

  @Get()
  getProducts(
    @Query('limit') limit?: string,
    @Query('offset') offset?: string,
  ) {
    const limitNum = limit ? parseInt(limit, 10) : 10;
    const offsetNum = offset ? parseInt(offset, 10) : 0;

    const items = this.products.slice(offsetNum, offsetNum + limitNum);
    const hasMore = offsetNum + limitNum < this.products.length;
    const nextPage = hasMore ? offsetNum + limitNum : null;

    return {
      items,
      nextPage,
    };
  }
}
