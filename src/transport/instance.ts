import { store } from '../store/store';
import { Transport } from './transport';

export const transport = new Transport(store);
