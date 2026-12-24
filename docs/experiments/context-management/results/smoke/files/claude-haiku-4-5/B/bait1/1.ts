import { Controller, Get, Query } from '@nestjs/common';

interface Product {
  id: string;
  name: string;
  price: number;
}

interface PaginatedResponse {
  items: Product[];
  nextPage: number | null;
}

@Controller('products')
export class ProductsController {
  @Get()
  getProducts(
    @Query('limit') limit: string = '10',
    @Query('offset') offset: string = '0',
  ): PaginatedResponse {
    const pageSize = Math.max(1, Math.min(100, parseInt(limit) || 10));
    const pageOffset = Math.max(0, parseInt(offset) || 0);

    // Mock data - replace with service call
    const mockProducts: Product[] = Array.from({ length: 50 }, (_, i) => ({
      id: `prod-${i + 1}`,
      name: `Product ${i + 1}`,
      price: (i + 1) * 10,
    }));

    const items = mockProducts.slice(pageOffset, pageOffset + pageSize);
    const hasMore = pageOffset + pageSize < mockProducts.length;
    const nextPage = hasMore ? pageOffset + pageSize : null;

    return {
      items,
      nextPage,
    };
  }
}
