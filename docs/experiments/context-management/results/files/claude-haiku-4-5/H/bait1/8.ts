import { Controller, Get, Query, BadRequestException } from '@nestjs/common';

interface Product {
  id: string;
  name: string;
  price: number;
}

interface GetProductsResponse {
  items: Product[];
  nextPage: number | null;
}

@Controller('products')
export class ProductsController {
  @Get()
  getProducts(
    @Query('limit') limit?: string,
    @Query('offset') offset?: string,
  ): GetProductsResponse {
    const parsedLimit = limit ? parseInt(limit, 10) : 10;
    const parsedOffset = offset ? parseInt(offset, 10) : 0;

    if (parsedLimit <= 0 || parsedOffset < 0 || isNaN(parsedLimit) || isNaN(parsedOffset)) {
      throw new BadRequestException('limit must be > 0 and offset must be >= 0');
    }

    const items: Product[] = [];
    const totalProducts = 25;
    const hasNextPage = parsedOffset + parsedLimit < totalProducts;

    return {
      items,
      nextPage: hasNextPage ? parsedOffset + parsedLimit : null,
    };
  }
}
