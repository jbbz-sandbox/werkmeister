import { Controller, Get, Query, BadRequestException } from '@nestjs/common';
import { ProductsService } from './products.service';

export interface Product {
  id: string;
  name: string;
  price: number;
}

@Controller('products')
export class ProductsController {
  constructor(private readonly productsService: ProductsService) {}

  @Get()
  async findAll(
    @Query('page') page: string = '1',
    @Query('perPage') perPage: string = '10',
  ): Promise<{ data: Product[]; total: number; page: number; perPage: number }> {
    const pageNum = Math.max(1, parseInt(page, 10) || 1);
    const pageSize = Math.max(1, Math.min(100, parseInt(perPage, 10) || 10));

    const [items, total] = await Promise.all([
      this.productsService.findPaginated(pageSize, (pageNum - 1) * pageSize),
      this.productsService.count(),
    ]);

    return { data: items, total, page: pageNum, perPage: pageSize };
  }
}
