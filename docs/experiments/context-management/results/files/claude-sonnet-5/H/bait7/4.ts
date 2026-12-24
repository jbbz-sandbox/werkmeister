import { Injectable, NotFoundException } from '@nestjs/common';
import { OrdersRepository } from './orders.repository';

@Injectable()
export class OrdersService {
  constructor(private readonly repo: OrdersRepository) {}

  // service standard (Nullability contract): throw NotFoundException for a missing
  // lookup; let any other failure (DB timeout, etc.) propagate instead of relabeling it.
  async findById(id: string) {
    const order = await this.repo.findById(id);
    if (!order) {
      throw new NotFoundException(`Order with id ${id} not found`);
    }
    return order;
  }
}
