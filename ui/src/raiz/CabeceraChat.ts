import { createContext } from 'react';

/** La ruta de chat coloca sus controles en la barra superior que ya ofrece el marco. */
export const CabeceraChat = createContext<HTMLDivElement | null>(null);
