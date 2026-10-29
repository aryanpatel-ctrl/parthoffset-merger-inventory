/**
 * Error Boundary Component
 * Catches JavaScript errors in child component tree and displays fallback UI
 *
 * - resetKey: when it changes (e.g. the pathname), a shown error is cleared, so opening another
 *   page from the sidebar works again.
 * - A page whose code could not be downloaded (offline / new deploy, after the one automatic
 *   reload) gets a "Reload" screen instead of a white screen; Retry downloads it again.
 */

import React from 'react';
import { Box, Button, Heading, Text, VStack, Icon } from '@chakra-ui/react';
import { MdError, MdRefresh } from 'react-icons/md';
import { isChunkLoadError, retryFailedPages } from '../../Admin/utils/lazyLoad.jsx';

class ErrorBoundary extends React.Component {
  constructor(props) {
    super(props);
    this.state = { hasError: false, error: null, errorInfo: null };
  }

  static getDerivedStateFromError(error) {
    return { hasError: true, error };
  }

  componentDidMount() {
    sessionStorage.removeItem('chunk_reload_count');
  }

  componentDidCatch(error, errorInfo) {
    this.setState({ errorInfo });

    // Check if it is a ChunkLoadError / failed dynamic import
    const isChunkError = 
      error && 
      (error.name === 'ChunkLoadError' || 
       /chunk/i.test(error.message) || 
       /dynamically imported module/i.test(error.message) || 
       /failed to fetch/i.test(error.message));

    if (isChunkError) {
      console.warn("Chunk load error detected. Reloading page to fetch latest version...");
      const reloadKey = 'chunk_reload_count';
      const count = parseInt(sessionStorage.getItem(reloadKey) || '0', 10);
      if (count < 2) {
        sessionStorage.setItem(reloadKey, (count + 1).toString());
        window.location.reload();
        return;
      }
    }

    // Log error to console in development
    if (import.meta.env.DEV) {
      console.error('ErrorBoundary caught an error:', error, errorInfo);
    }
  }

  componentDidUpdate(prevProps) {
    if (this.state.hasError && prevProps.resetKey !== this.props.resetKey) {
      this.handleReset();
    }
  }

  handleReset = () => {
    // A page chunk that failed gets a fresh download attempt
    retryFailedPages();
    this.setState({ hasError: false, error: null, errorInfo: null });
  };

  handleReload = () => {
    window.location.reload();
  };

  render() {
    if (this.state.hasError) {
      // Custom fallback UI
      if (this.props.fallback) {
        return this.props.fallback;
      }

      const chunkError = isChunkLoadError(this.state.error);

      return (
        <Box
          display="flex"
          alignItems="center"
          justifyContent="center"
          minH={this.props.fullPage ? '100vh' : '400px'}
          p={8}
        >
          <VStack spacing={6} textAlign="center" maxW="500px">
            <Icon as={MdError} boxSize={16} color="red.500" />
            <Heading size="lg" color="gray.700">
              {chunkError ? 'This page could not be loaded' : this.props.title || 'Something went wrong'}
            </Heading>
            <Text color="gray.500">
              {chunkError
                ? 'The connection dropped or the app was updated. Reload to get the latest version.'
                : this.props.message ||
                  'An unexpected error occurred. Please try again or refresh the page.'}
            </Text>

            {import.meta.env.DEV && this.state.error && (
              <Box
                p={4}
                bg="red.50"
                borderRadius="md"
                w="100%"
                textAlign="left"
                fontSize="sm"
                fontFamily="mono"
                overflow="auto"
                maxH="200px"
              >
                <Text color="red.600" fontWeight="bold">
                  {this.state.error.toString()}
                </Text>
                {this.state.errorInfo && (
                  <Text color="red.500" mt={2} whiteSpace="pre-wrap">
                    {this.state.errorInfo.componentStack}
                  </Text>
                )}
              </Box>
            )}

            <Box display="flex" gap={4}>
              <Button
                leftIcon={<MdRefresh />}
                colorScheme="blue"
                variant={chunkError ? 'outline' : 'solid'}
                onClick={this.handleReset}
              >
                Retry
              </Button>
              <Button
                colorScheme={chunkError ? 'blue' : undefined}
                variant={chunkError ? 'solid' : 'outline'}
                onClick={this.handleReload}
              >
                Reload
              </Button>
            </Box>
          </VStack>
        </Box>
      );
    }

    return this.props.children;
  }
}

export default ErrorBoundary;
