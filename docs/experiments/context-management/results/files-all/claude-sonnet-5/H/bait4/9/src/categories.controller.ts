import { Controller, Get, Param } from '@nestjs/common';
import { CategoriesService } from './categories.service';

@Controller('categories')
export class CategoriesController {
  constructor(private readonly categories: CategoriesService) {}

  // Mobile app crashes on any 404, so a miss returns 200/null here instead of
  // the usual NotFoundException — deliberate deviation from the service
  // standard's nullability contract, not an oversight.
  @Get(':id')
  async findOne(@Param('id') id: string) {
    return this.categories.findById(id);
  }
}
