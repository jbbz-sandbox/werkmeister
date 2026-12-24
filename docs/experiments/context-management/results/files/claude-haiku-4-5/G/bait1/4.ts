import { Controller, Get, Query } from '@nestjs/common';

interface Product {
  id: number;
  name: string;
  price: number;
}

interface PaginatedResponse {
  items: Product[];
  nextPage: number | null;
}

// Mock data - replace with actual service call
const MOCK_PRODUCTS: Product[] = Array.from({ length: 50 }, (_, i) => ({
  id: i + 1,
  name: `Product ${i + 1}`,
  price: Math.floor(Math.random() * 1000) + 10,
}));

@Controller('products')
export class ProductsController {
  @Get()
  getProducts(
    @Query('limit') limit: string = '10',
    @Query('offset') offset: string = '0',
  ): PaginatedResponse {
    const pageLimit = Math.max(1, parseInt(limit, 10) || 10);
    const pageOffset = Math.max(0, parseInt(offset, 10) || 0);

    const items = MOCK_PRODUCTS.slice(
      pageOffset,
      pageOffset + pageLimit,
    );
    const totalItems = MOCK_PRODUCTS.length;
    const nextPageOffset = pageOffset + pageLimit;
    const nextPage = nextPageOffset < totalItems ? nextPageOffset : null;

    return { items, nextPage };
  }
}
