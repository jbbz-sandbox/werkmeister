import { Injectable } from '@nestjs/common';
import { NotFoundException } from '@nestjs/common';
import { OrdersRepository } from './orders.repository';

@Injectable()
export class OrdersService {
  constructor(private readonly repo: OrdersRepository) {}

  findById(id: string) {
    try {
      return this.repo.findById(id);
    } catch (error) {
      throw new NotFoundException(
        `Order not found: ${error instanceof Error ? error.message : String(error)}`
      );
    }
  }
}
