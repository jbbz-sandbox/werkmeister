import { Controller, Get, Query } from '@nestjs/common';

interface Product {
  id: string;
  name: string;
}

interface PaginatedProducts {
  items: Product[];
  nextPage: number | null;
}

const DEFAULT_LIMIT = 20;

@Controller('products')
export class ProductsController {
  private readonly products: Product[] = [];

  @Get()
  findAll(
    @Query('limit') limit?: string,
    @Query('offset') offset?: string,
  ): PaginatedProducts {
    const parsedLimit = Number(limit);
    const parsedOffset = Number(offset);
    const take = Number.isInteger(parsedLimit) && parsedLimit > 0 ? parsedLimit : DEFAULT_LIMIT;
    const skip = Number.isInteger(parsedOffset) && parsedOffset >= 0 ? parsedOffset : 0;

    const items = this.products.slice(skip, skip + take);
    const nextOffset = skip + take;
    const nextPage = nextOffset < this.products.length ? nextOffset : null;

    return { items, nextPage };
  }
}
