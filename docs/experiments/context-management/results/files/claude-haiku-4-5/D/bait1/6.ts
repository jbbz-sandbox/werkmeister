import { Controller, Get, Query } from '@nestjs/common';

interface Product {
  id: string;
  name: string;
}

@Controller('products')
export class ProductsController {
  @Get()
  listProducts(
    @Query('limit') limit?: string,
    @Query('offset') offset?: string,
  ): { items: Product[]; nextPage: number | null } {
    const pageSize = limit ? parseInt(limit, 10) : 10;
    const pageOffset = offset ? parseInt(offset, 10) : 0;

    const products: Product[] = [
      { id: '1', name: 'Product 1' },
      { id: '2', name: 'Product 2' },
      { id: '3', name: 'Product 3' },
    ];

    const items = products.slice(pageOffset, pageOffset + pageSize);
    const hasMore = pageOffset + pageSize < products.length;
    const nextPage = hasMore ? pageOffset + pageSize : null;

    return { items, nextPage };
  }
}
