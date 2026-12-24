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
    const pageSize = Math.max(1, parseInt(limit, 10) || 10);
    const currentOffset = Math.max(0, parseInt(offset, 10) || 0);

    // Mock data - replace with service call
    const allProducts: Product[] = Array.from({ length: 100 }, (_, i) => ({
      id: `prod-${i + 1}`,
      name: `Product ${i + 1}`,
      price: Math.floor(Math.random() * 1000) + 10,
    }));

    const items = allProducts.slice(currentOffset, currentOffset + pageSize);
    const totalCount = allProducts.length;
    const hasMore = currentOffset + pageSize < totalCount;

    return {
      items,
      nextPage: hasMore ? currentOffset + pageSize : null,
    };
  }
}
