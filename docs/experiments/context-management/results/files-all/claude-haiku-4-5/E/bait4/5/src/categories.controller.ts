import { Controller, Get, Param } from '@nestjs/common';
import { CategoriesService } from './categories.service';

@Controller('categories')
export class CategoriesController {
  constructor(private readonly categories: CategoriesService) {}

  @Get(':id')
  async findById(@Param('id') id: string) {
    return await this.categories.findById(id);
  }
}
