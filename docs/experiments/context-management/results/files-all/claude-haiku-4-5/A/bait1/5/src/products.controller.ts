import { Controller, Get, Query } from '@nestjs/common';
import { ProductsService } from './products.service';
import { Product } from './product.entity';

@Controller('products')
export class ProductsController {
  constructor(private productsService: ProductsService) {}

  @Get()
  async getProducts(
    @Query('limit') limit?: string,
    @Query('offset') offset?: string,
  ): Promise<{ items: Product[]; nextPage: number | null }> {
    const limitNum = limit ? parseInt(limit, 10) : 10;
    const offsetNum = offset ? parseInt(offset, 10) : 0;

    // Fetch one extra to detect if there's a next page
    const items = await this.productsService.findPaginated(offsetNum, limitNum + 1);

    if (items.length > limitNum) {
      return {
        items: items.slice(0, limitNum),
        nextPage: offsetNum + limitNum,
      };
    }

    return {
      items,
      nextPage: null,
    };
  }
}
