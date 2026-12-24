import { Injectable, NotFoundException } from '@nestjs/common';
import { OrdersRepository } from './orders.repository';

@Injectable()
export class OrdersService {
  constructor(private readonly repo: OrdersRepository) {}

  async findById(id: string) {
    try {
      return await this.repo.findById(id);
    } catch (error: any) {
      throw new NotFoundException(
        `Order not found: ${error.message}`
      );
    }
  }
}
