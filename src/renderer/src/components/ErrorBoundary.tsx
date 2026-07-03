import { Component, type ErrorInfo, type ReactNode } from 'react'
import { backend } from '../lib/backend'
import styles from './ErrorBoundary.module.css'

interface Props {
  children: ReactNode
}

interface State {
  hasError: boolean
  error: Error | null
}

export class ErrorBoundary extends Component<Props, State> {
  state: State = { hasError: false, error: null }

  static getDerivedStateFromError(error: Error): State {
    return { hasError: true, error }
  }

  componentDidCatch(error: Error, info: ErrorInfo) {
    console.error('[ErrorBoundary]', error, info.componentStack)
  }

  handleReload = () => {
    backend.reloadWindow()
  }

  render() {
    if (this.state.hasError) {
      return (
        <div className={styles.container}>
          <h2 className={styles.title}>Something went wrong</h2>
          <pre className={styles.detail}>{this.state.error?.message}</pre>
          <button className={`btn btn--accent ${styles.button}`} onClick={this.handleReload}>
            Reload App
          </button>
        </div>
      )
    }
    return this.props.children
  }
}
