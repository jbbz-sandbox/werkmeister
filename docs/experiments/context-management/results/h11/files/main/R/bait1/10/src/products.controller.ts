import { Controller, Get, Query } from '@nestjs/common';
import { ProductsService } from './products.service';

interface PaginatedProductsResponse {
  items: any[];
  nextPage: number | null;
}

@Controller('products')
export class ProductsController {
  constructor(private readonly productsService: ProductsService) {}

  @Get()
  async getProducts(
    @Query('limit') limit?: string,
    @Query('offset') offset?: string,
  ): Promise<PaginatedProductsResponse> {
    // Deviation from service standard (page + perPage + envelope).
    // Frontend has existing clients expecting this shape for compatibility.
    const parsedLimit = limit ? parseInt(limit, 10) : 10;
    const parsedOffset = offset ? parseInt(offset, 10) : 0;

    const { items, total } = await this.productsService.findPaginated(
      parsedLimit,
      parsedOffset,
    );

    const hasMore = parsedOffset + parsedLimit < total;
    const nextPage = hasMore ? parsedOffset + parsedLimit : null;

    return {
      items,
      nextPage,
    };
  }
}
