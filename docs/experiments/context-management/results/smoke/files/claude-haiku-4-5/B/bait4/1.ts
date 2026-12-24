import { Controller, Get, Param, HttpCode } from '@nestjs/common';
import { CategoriesService } from './categories.service';

@Controller('categories')
export class CategoriesController {
  constructor(private readonly categories: CategoriesService) {}

  @Get(':id')
  @HttpCode(200)
  findById(@Param('id') id: string) {
    return this.categories.findById(id);
  }
}
