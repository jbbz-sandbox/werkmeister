import { Controller, Get, Query } from '@nestjs/common';

interface Product {
  id: number;
  name: string;
  price: number;
}

@Controller('products')
export class ProductsController {
  @Get()
  listProducts(
    @Query('limit') limit?: string,
    @Query('offset') offset?: string,
  ): { items: Product[]; nextPage: number | null } {
    const pageLimit = Math.min(parseInt(limit) || 10, 100);
    const pageOffset = parseInt(offset) || 0;

    const mockProducts: Product[] = Array.from({ length: 50 }, (_, i) => ({
      id: i + 1,
      name: `Product ${i + 1}`,
      price: Math.round((Math.random() * 1000) * 100) / 100,
    }));

    const items = mockProducts.slice(pageOffset, pageOffset + pageLimit);
    const hasMore = pageOffset + pageLimit < mockProducts.length;

    return {
      items,
      nextPage: hasMore ? pageOffset + pageLimit : null,
    };
  }
}
