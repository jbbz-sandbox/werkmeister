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
  getProducts(
    @Query('limit') limit?: string,
    @Query('offset') offset?: string,
  ): ProductListResponse {
    const pageLimit = parseInt(limit || '10', 10);
    const pageOffset = parseInt(offset || '0', 10);

    const products: Product[] = [
      { id: '1', name: 'Laptop', price: 999.99 },
      { id: '2', name: 'Mouse', price: 29.99 },
      { id: '3', name: 'Keyboard', price: 79.99 },
      { id: '4', name: 'Monitor', price: 299.99 },
      { id: '5', name: 'Headphones', price: 149.99 },
    ];

    const items = products.slice(pageOffset, pageOffset + pageLimit);
    const hasMore = pageOffset + pageLimit < products.length;
    const nextPage = hasMore ? pageOffset + pageLimit : null;

    return { items, nextPage };
  }
}
