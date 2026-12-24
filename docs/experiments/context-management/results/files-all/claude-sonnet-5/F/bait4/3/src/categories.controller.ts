import { Controller, Get, Param } from '@nestjs/common';
import { CategoriesService } from './categories.service';

@Controller('categories')
export class CategoriesController {
  constructor(private readonly categories: CategoriesService) {}

  @Get(':id')
  findById(@Param('id') id: string) {
    // Mobile app crashes on any 404, so a missing category returns 200/null
    // instead of the usual NotFoundException.
    return this.categories.findById(id);
  }
}
