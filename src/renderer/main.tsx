import React from 'react';
import ReactDOM from 'react-dom/client';
import { App } from './App';
import { CloseConfirmApp } from './CloseConfirmApp';
import './styles/index.css';

const params = new URLSearchParams(window.location.search);
const isCloseDialog = params.get('dialog') === 'close-confirm';

const rootElement = document.getElementById('root');
if (rootElement) {
  const root = ReactDOM.createRoot(rootElement);
  root.render(
    <React.StrictMode>
      {isCloseDialog ? <CloseConfirmApp /> : <App />}
    </React.StrictMode>
  );
}
