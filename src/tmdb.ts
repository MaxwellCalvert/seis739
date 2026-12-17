const TMDB_API_BASE = 'https://api.themoviedb.org/3';
const TMDB_POSTER_BASE = 'https://image.tmdb.org/t/p/w342';

export interface TmdbMovieSummary {
  tmdbId: number;
  title: string;
  releaseYear: number | null;
  posterUrl: string | null;
  overview: string;
  tmdbUrl: string;
  popularity: number | null;
}

interface TmdbSearchMovie {
  id: number;
  title: string;
  release_date?: string;
  poster_path?: string | null;
  overview?: string;
}

interface TmdbSearchResponse {
  results?: TmdbSearchMovie[];
}

interface TmdbMovieDetails {
  id: number;
  title: string;
  release_date?: string;
  poster_path?: string | null;
  overview?: string;
  popularity?: number;
}

export class TmdbConfigurationError extends Error {}

export class TmdbApiError extends Error {
  constructor(readonly status: number) {
    super(`TMDB request failed with status ${status}`);
  }
}

function tmdbConfiguration(): {
  accessToken: string | null;
  apiKey: string | null;
} {
  const accessToken =
    process.env.TMDB_API_READ_ACCESS_TOKEN?.trim() || null;
  const apiKey = process.env.TMDB_API_KEY?.trim() || null;

  return { accessToken, apiKey };
}

function tmdbRequestHeaders(accessToken: string | null): Headers {
  const headers = new Headers({
    Accept: 'application/json',
  });

  if (accessToken) {
    headers.set('Authorization', `Bearer ${accessToken}`);
  }

  return headers;
}

async function tmdbRequest<T>(
  path: string,
  parameters: URLSearchParams,
): Promise<T> {
  const { accessToken, apiKey } = tmdbConfiguration();

  if (!accessToken && !apiKey) {
    throw new TmdbConfigurationError(
      'TMDB_API_READ_ACCESS_TOKEN or TMDB_API_KEY is required',
    );
  }

  if (!accessToken && apiKey) {
    parameters.set('api_key', apiKey);
  }

  const url = new URL(`${TMDB_API_BASE}${path}`);
  url.search = parameters.toString();

  const response = await fetch(url, {
    headers: tmdbRequestHeaders(accessToken),
  });

  if (!response.ok) {
    throw new TmdbApiError(response.status);
  }

  return response.json() as Promise<T>;
}

function releaseYear(releaseDate: string | undefined): number | null {
  if (!releaseDate) {
    return null;
  }

  const year = Number(releaseDate.slice(0, 4));
  return Number.isInteger(year) ? year : null;
}

function summarizeMovie(
  movie: TmdbSearchMovie | TmdbMovieDetails,
): TmdbMovieSummary {
  return {
    tmdbId: movie.id,
    title: movie.title,
    releaseYear: releaseYear(movie.release_date),
    posterUrl: movie.poster_path
      ? `${TMDB_POSTER_BASE}${movie.poster_path}`
      : null,
    overview: movie.overview ?? '',
    tmdbUrl: `https://www.themoviedb.org/movie/${movie.id}`,
    popularity:
      'popularity' in movie &&
      typeof movie.popularity === 'number'
        ? movie.popularity
        : null,
  };
}

export async function searchTmdbMovies(
  query: string,
): Promise<TmdbMovieSummary[]> {
  const parameters = new URLSearchParams({
    query,
    include_adult: 'false',
    language: 'en-US',
    page: '1',
  });
  const response = await tmdbRequest<TmdbSearchResponse>(
    '/search/movie',
    parameters,
  );

  return (response.results ?? [])
    .slice(0, 5)
    .map(summarizeMovie);
}

export async function getTmdbMovie(
  tmdbId: number,
): Promise<TmdbMovieSummary> {
  const parameters = new URLSearchParams({
    language: 'en-US',
  });
  const response = await tmdbRequest<TmdbMovieDetails>(
    `/movie/${tmdbId}`,
    parameters,
  );

  return summarizeMovie(response);
}
